import { t } from '@/text';
import type { ShareUiError } from '../shareSheetTypes';

/** One message per task grant failure; the codes stay the task resource owner's. */
export function presentTaskShareFailure(code: string): ShareUiError {
  switch (code) {
    case 'task_resource_unsupported':
      return {
        code,
        message: t('shareSheet.tasks.errors.updateRequired'),
        retryable: false,
      };
    case 'unavailable':
    case 'task_unavailable':
    case 'unsupported_action':
    case 'not_authenticated':
      return {
        code,
        message: t('shareSheet.tasks.errors.unavailable'),
        retryable: false,
      };
    case 'task_access_forbidden':
      return {
        code,
        message: t('shareSheet.tasks.errors.ownerOnly'),
        retryable: false,
      };
    case 'task_not_found':
      return {
        code,
        message: t('shareSheet.tasks.errors.notFound'),
        retryable: false,
      };
    case 'task_access_revoked':
      return {
        code,
        message: t('shareSheet.tasks.errors.noAccess'),
        retryable: false,
      };
    case 'task_subject_not_found':
    case 'task_subject_ineligible':
    case 'task_owner_grant_invalid':
      return {
        code,
        message: t('shareSheet.tasks.errors.subjectUnavailable'),
        retryable: false,
      };
    default:
      return {
        code,
        message: t('shareSheet.tasks.errors.failed'),
        retryable: true,
      };
  }
}

export function failureCode(
  result: unknown,
  parsed?: Readonly<{ status: string; reason?: string }> | null,
): string {
  if (parsed) return parsed.reason ?? parsed.status;
  const record =
    result && typeof result === 'object'
      ? (result as Record<string, unknown>)
      : {};
  return typeof record.errorCode === 'string'
    ? record.errorCode
    : 'task_access_failed';
}
