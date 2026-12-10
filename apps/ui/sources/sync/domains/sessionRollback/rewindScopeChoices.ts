import type { SessionRollbackMode } from '@happier-dev/protocol/sessions/rollback';
import type {
  CheckpointCodeRollbackBackupMode,
  SessionRollbackCodeMode,
} from '@happier-dev/protocol/sessions/control/rollback/checkpointCodeRollback';

import { resolveCheckpointCodeRollbackChoices } from './checkpointCodeRollback';

/** What one rewind choice runs: the Agent's own rewind in a mode it published, or Happier's Git checkpoint. */
export type RewindScopeSelection =
  | Readonly<{ kind: 'native'; mode: SessionRollbackMode }>
  | Readonly<{
      kind: 'checkpoint';
      mode: SessionRollbackCodeMode;
      backupMode: CheckpointCodeRollbackBackupMode;
    }>;

export type RewindScopeChoice = Readonly<{
  /** Stable key for selection and test ids: the native or checkpoint mode. */
  id: SessionRollbackMode | SessionRollbackCodeMode;
  selection: RewindScopeSelection;
  /** Advanced choices stay one press away. */
  primary: boolean;
  enabled: boolean;
  /** A code-only checkpoint leaves the transcript as it is; the person says so before it runs. */
  requiresAdvancedConfirmation: boolean;
}>;

/**
 * How the rewind action proceeds. `direct` runs at once (one conversation scope, nothing destructive to files);
 * `choose` opens the shared rewind sheet with these choices: one choice is a confirmation of a file restore.
 */
export type RewindScopePlan =
  | Readonly<{ kind: 'direct'; mode?: SessionRollbackMode }>
  | Readonly<{ kind: 'choose'; choices: readonly RewindScopeChoice[] }>;

/** The Agent's published scopes in the order a person reads them: everything, then the conversation, then files. */
const NATIVE_SCOPE_ORDER: readonly SessionRollbackMode[] = [
  'conversation_and_workspace',
  'conversation_only',
  'workspace_only',
];

function restoresWorkspace(mode: SessionRollbackMode): boolean {
  return mode !== 'conversation_only';
}

/** Whether a choice removes the selected turn and what followed it from the conversation. */
export function rewindSelectionRestoresConversation(
  selection: RewindScopeSelection | undefined,
): boolean {
  if (!selection) return true;
  return selection.kind === 'native'
    ? selection.mode !== 'workspace_only'
    : selection.mode === 'conversation_only' ||
        selection.mode.startsWith('conversation_and_code_');
}

/**
 * The one decision of what a transcript rewind offers. The Agent's published rollback modes are authoritative: when it
 * restores files itself, its own scopes are offered and Happier's Git checkpoint is not offered beside them. Without a
 * native file scope, exact checkpoint evidence offers the checkpoint choices. A single conversation scope runs at once.
 */
export function resolveRewindScopePlan(
  input: Readonly<{
    /** The Session's published rollback modes; absent for an Agent that publishes none (legacy conversation rewind). */
    rollbackModes?: readonly SessionRollbackMode[];
    checkpoint?: Readonly<{ conversationRollbackSupported: boolean }>;
  }>,
): RewindScopePlan {
  const modes = NATIVE_SCOPE_ORDER.filter(
    (mode) => input.rollbackModes?.includes(mode) === true,
  );
  if (modes.some(restoresWorkspace)) {
    return {
      kind: 'choose',
      choices: modes.map((mode) => ({
        id: mode,
        selection: { kind: 'native', mode },
        primary: true,
        enabled: true,
        requiresAdvancedConfirmation: false,
      })),
    };
  }
  if (input.checkpoint) {
    return {
      kind: 'choose',
      choices: resolveCheckpointCodeRollbackChoices({
        conversationRollbackSupported:
          input.checkpoint.conversationRollbackSupported,
      }).map((choice) => ({
        id: choice.mode,
        selection: {
          kind: 'checkpoint',
          mode: choice.mode,
          backupMode: choice.backupMode,
        },
        primary: choice.primary,
        enabled: choice.enabled,
        requiresAdvancedConfirmation: choice.requiresAdvancedConfirmation,
      })),
    };
  }
  return modes.length > 0
    ? { kind: 'direct', mode: modes[0] }
    : { kind: 'direct' };
}
