import * as React from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import type { SessionRollbackMode } from '@happier-dev/protocol/sessions/rollback';

import { showTranscriptRewindSheet } from '@/components/sessions/transcript/TranscriptRewindSheet';
import type { TranscriptRewindOutcome } from '@/components/sessions/transcript/transcriptRollbackActionRunner';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { resolveRewindScopePlan } from '@/sync/domains/sessionRollback/rewindScopeChoices';

type SpecimenState =
  | 'choose'
  | 'files'
  | 'checkpoint'
  | 'inflight'
  | 'refused'
  | 'partial'
  | 'unreachable';

// What each Agent family publishes today: OpenCode and Qwen offer both scopes, the Claude SDK files only.
const MODES: Readonly<
  Record<'both' | 'files', readonly SessionRollbackMode[]>
> = {
  both: ['conversation_only', 'conversation_and_workspace'],
  files: ['workspace_only'],
};

/** What pressing the primary returns in each state; `inflight` never settles. */
function outcomeFor(state: SpecimenState): Promise<TranscriptRewindOutcome> {
  switch (state) {
    case 'inflight':
      return new Promise(() => undefined);
    case 'refused':
      return Promise.resolve({
        kind: 'refused',
        message: 'The exact provider rewind point is unavailable.',
      });
    case 'partial':
      return Promise.resolve({
        kind: 'partial',
        message: 'OpenCode kept no file snapshot for that turn.',
      });
    case 'unreachable':
      return Promise.resolve({
        kind: 'failed',
        failure: {
          ok: false,
          errorCode: 'target_unavailable',
          error: 'target_unavailable',
        },
      });
    default:
      return Promise.resolve({ kind: 'done' });
  }
}

/**
 * The transcript rewind sheet with fixture scopes (`?state=choose|files|checkpoint|inflight|refused|partial|unreachable`):
 * the real sheet and chrome; the primary settles the way the state names, without a Session.
 */
export default function RewindSheetSpecimen() {
  const { state } = useLocalSearchParams<{ state?: string }>();
  const shown: SpecimenState =
    state === 'files' ||
    state === 'checkpoint' ||
    state === 'inflight' ||
    state === 'refused' ||
    state === 'partial' ||
    state === 'unreachable'
      ? state
      : 'choose';
  const open = React.useCallback(() => {
    const plan = resolveRewindScopePlan(
      shown === 'checkpoint'
        ? {
            rollbackModes: ['conversation_only'],
            checkpoint: { conversationRollbackSupported: true },
          }
        : {
            rollbackModes:
              shown === 'files' || shown === 'refused'
                ? MODES.files
                : MODES.both,
          },
    );
    if (plan.kind !== 'choose') return;
    void showTranscriptRewindSheet({
      choices: plan.choices,
      targetKind: 'before_user_message',
      run: () => outcomeFor(shown),
    });
  }, [shown]);
  React.useEffect(() => {
    open();
  }, [open]);
  return (
    <View style={{ padding: 24, alignItems: 'flex-start' }}>
      <RoundButton title="Rewind" onPress={open} />
    </View>
  );
}
