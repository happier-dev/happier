import type { ProjectSourceMoveContinuityFailureV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveActionExecutionErrorMessage, resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

const moveContinuityMessages = {
  source_move_computers_unavailable: 'projects.sources.moveComputersUnavailable',
  source_move_documents_unavailable: 'projects.sources.moveDocumentsUnavailable',
  source_move_secrets_unavailable: 'projects.sources.moveSecretsUnavailable',
  deployment_conflict: 'projects.sources.moveDocumentsUnavailable',
  deployment_content_unavailable: 'projects.sources.moveDocumentsUnavailable',
} satisfies Record<ProjectSourceMoveContinuityFailureV1 | 'deployment_conflict' | 'deployment_content_unavailable', Parameters<typeof t>[0]>;

export function presentProjectSourceReadIssue(issue: string | null, homeName: string) {
  return presentProjectSourceIssue(issue, homeName, undefined, undefined, t('projects.sources.readFailed'));
}

/** What a Source's issue tells the person (its page banner, and Deploy an app when saving a pasted repository). */
export function presentProjectSourceIssue(
  issue: string | null,
  homeName: string,
  moveFailure?: ActionExecuteFailure,
  moveDocumentRecipients?: readonly (string | null)[],
  /** What failed when the issue names no cause of its own; a read passes its own sentence. */
  failedTitle: string = t('projects.sources.saveFailed'),
): Readonly<{
  title: string;
  description?: string;
  details?: readonly string[];
  tone: 'warning' | 'neutral' | 'danger';
}> | null {
  const awaitingSignIn = moveDocumentRecipients?.length ? t('projects.sources.moveDocumentsAwaitingSignIn', {
    names: joinList(moveDocumentRecipients.map(name => name ?? t('teams.entry.unnamedAccount'))),
  }) : undefined;
  switch (issue) {
    case null:
      return null;
    case 'move_documents_awaiting_sign_in':
      return awaitingSignIn ? { tone: 'neutral', title: awaitingSignIn } : null;
    case 'move_partial':
    case 'move_failed': {
      const title = issue === 'move_partial' ? t('projects.sources.moveIncomplete') : t('projects.sources.moveFailed');
      if (!moveFailure) return { title, tone: 'warning' };
      const continuityMessage = Object.entries(moveContinuityMessages).find(([code]) => code === moveFailure.errorCode)?.[1];
      const description = continuityMessage ? t(continuityMessage) : moveFailure.errorCode === 'recipient_encryption_incompatible'
        ? t('projects.sources.moveReview.encryptedComputers')
        : resolveActionExecutionFailureMessage(moveFailure, title, { closedCodesOnly: true });
      const reasons = [description === title ? undefined : description, awaitingSignIn].filter(Boolean).join(' ');
      return { title, ...(reasons ? { description: reasons } : {}), details: [moveFailure.errorCode], tone: 'warning' };
    }
    case 'source_unavailable':
      return {
        title: t('projects.sources.unavailable'),
        description: t('projects.sources.unavailableBody'),
        tone: 'neutral',
      };
    case 'source_access_denied':
    case 'action_forbidden':
      return {
        title: t('errors.permissionDenied'),
        tone: 'warning',
      };
    case 'outcome_unknown':
      return {
        title: t('projects.sources.outcomeUnknown'),
        description: t('projects.sources.outcomeUnknownBody'),
        tone: 'warning',
      };
    case 'home_unreachable':
      return {
        title: t('projects.sources.offline', { home: homeName }),
        tone: 'warning',
      };
    case 'source_backend_unavailable':
      return {
        title: t('projects.sources.backendUnavailable'),
        tone: 'neutral',
      };
    case 'source_invalid':
      return { title: t('projects.sources.addressInvalid'), tone: 'warning' };
    case 'setting_declaration_unavailable':
    case 'setting_target_mismatch':
    case 'invalid_setting_value':
      return { title: failedTitle, description: resolveActionExecutionErrorMessage({ code: issue }, failedTitle, { closedCodesOnly: true }), tone: 'warning' };
    case 'source_conflict':
      return null;
    default:
      return { title: failedTitle, tone: 'warning' };
  }
}
