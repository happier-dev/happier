import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

/** What a Source's issue tells the person (its page banner, and Deploy an app when saving a pasted repository). */
export function presentProjectSourceIssue(
  issue: string | null,
  homeName: string,
  moveFailure?: ActionExecuteFailure,
): Readonly<{
  title: string;
  description?: string;
  details?: readonly string[];
  tone: 'warning' | 'neutral' | 'danger';
}> | null {
  switch (issue) {
    case null:
      return null;
    case 'move_partial':
    case 'move_failed': {
      const title = issue === 'move_partial' ? t('projects.sources.moveIncomplete') : t('projects.sources.moveFailed');
      if (!moveFailure) return { title, tone: 'warning' };
      const description = moveFailure.errorCode === 'recipient_encryption_incompatible'
        ? t('projects.sources.moveReview.encryptedComputers')
        : resolveActionExecutionFailureMessage(moveFailure, title, { closedCodesOnly: true });
      return { title, ...(description && description !== title ? { description } : {}), details: [moveFailure.errorCode], tone: 'warning' };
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
    case 'source_conflict':
      return null;
    default:
      return { title: t('projects.sources.saveFailed'), tone: 'warning' };
  }
}
