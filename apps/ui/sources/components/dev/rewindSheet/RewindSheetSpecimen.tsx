import * as React from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import type { SessionRollbackMode } from '@happier-dev/protocol/sessions/rollback';

import { showTranscriptRewindSheet } from '@/components/sessions/transcript/TranscriptRewindSheet';
import type { TranscriptRewindOutcome } from '@/components/sessions/transcript/transcriptRewindOutcome';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { resolveRewindScopePlan } from '@/sync/domains/sessionRollback/rewindScopeChoices';

const SPECIMEN_STATES = [
  'choose',
  'files',
  'checkpoint',
  'inflight',
  'refused',
  'partial',
  'conflict',
  'checkpoint-refused',
  'other-changes',
  'other-changes-many',
  'unrecorded',
  'unrecorded-files-restored',
  'unrecorded-files-failed',
  'unreachable',
] as const;
type SpecimenState = (typeof SPECIMEN_STATES)[number];

// What each Agent family publishes today: OpenCode and Qwen offer both scopes, the Claude SDK files only.
const MODES: Readonly<
  Record<'both' | 'files', readonly SessionRollbackMode[]>
> = {
  both: ['conversation_only', 'conversation_and_workspace'],
  files: ['workspace_only'],
};

// What the daemon reports when the rewind ran but its range was not recorded: a code, never a message.
const NOT_RECORDED = { code: 'session_rollback_range_not_recorded' } as const;
// What OpenCode reports when it kept no file snapshot for the turn: a typed code, never prose.
const OPENCODE_NO_SNAPSHOT = { scope: 'workspace', code: 'opencode_rollback_snapshot_unavailable' } as const;

/** What pressing the primary returns in each state; `inflight` never settles. */
function outcomeFor(state: SpecimenState): Promise<TranscriptRewindOutcome> {
  switch (state) {
    case 'inflight':
      return new Promise(() => undefined);
    case 'refused':
      return Promise.resolve({ kind: 'refused', code: 'native_conversation_rollback_mode_unsupported' });
    case 'partial':
      return Promise.resolve({ kind: 'partial', workspaceFailure: OPENCODE_NO_SNAPSHOT });
    case 'conflict':
      return Promise.resolve({ kind: 'partial', checkpointStatus: 'conflict' });
    case 'checkpoint-refused':
      return Promise.resolve({ kind: 'refused', checkpointStatus: 'aborted' });
    case 'other-changes':
    case 'other-changes-many':
      return Promise.resolve({
        kind: 'otherChangesInTurn',
        skippedPaths: state === 'other-changes'
          ? ['notes/today.md', 'src/config.ts']
          : Array.from({ length: 41 }, (_, index) => `src/generated/client/model${index + 1}.ts`),
        confirm: () => Promise.resolve({ kind: 'done', backupCheckpointRef: 'refs/happier/checkpoints/session/rollback-backup/rewind-1' }),
      });
    case 'unrecorded':
    case 'unrecorded-files-restored':
      return Promise.resolve({
        kind: 'partial',
        rangePublicationFailure: NOT_RECORDED,
        filesRestored: state === 'unrecorded-files-restored',
      });
    case 'unrecorded-files-failed':
      return Promise.resolve({
        kind: 'partial',
        rangePublicationFailure: NOT_RECORDED,
        workspaceFailure: OPENCODE_NO_SNAPSHOT,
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
 * The transcript rewind sheet with fixture scopes (`?state=` one of `SPECIMEN_STATES`; `conflict`,
 * `checkpoint-refused` and `other-changes` settle through the Git checkpoint):
 * the real sheet and chrome; the primary settles the way the state names, without a Session.
 */
export default function RewindSheetSpecimen() {
  const { state } = useLocalSearchParams<{ state?: string }>();
  const shown: SpecimenState =
    SPECIMEN_STATES.find((candidate) => candidate === state) ?? 'choose';
  const open = React.useCallback(() => {
    const plan = resolveRewindScopePlan(
      shown === 'checkpoint' || shown === 'conflict' || shown === 'checkpoint-refused' || shown.startsWith('other-changes')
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
