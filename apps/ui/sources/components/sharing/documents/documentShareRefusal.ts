import type { RefusedReader } from '@/sync/ops/discussions/taskReturnEditionShareError';
import { t } from '@/text';

/** Why the Home gives somebody no access to a document, in words, for a reason a second press doesn't change. */
export function documentShareRefusal(code: string, /** Whom it is about, where the window shares with several. */ reader: RefusedReader | null = null): string | null {
    switch (code) {
        case 'unsupported_action':
        case 'artifact_access_unavailable':
        case 'not_authenticated':
            return t('shareSheet.documents.errors.unavailable');
        case 'artifact_access_forbidden':
            return t('shareSheet.documents.errors.ownerOnly');
        case 'artifact_not_found':
            return t('shareSheet.documents.errors.notFound');
        case 'artifact_access_revoked':
            return t('shareSheet.documents.errors.noAccess');
        case 'artifact_subject_not_found':
        case 'artifact_subject_ineligible':
        case 'artifact_owner_grant_invalid':
            if (!reader) return t('shareSheet.documents.errors.subjectUnavailable');
            // The Home says the same of a stranger and of an Account that is closed, so the rule stands beside the name instead of a verdict.
            return [t('session.collaboration.discussion.reviewedAudience.readerRefused', { name: reader.name ?? t('session.collaboration.unnamed') }),
                reader.person && code === 'artifact_subject_ineligible' ? t('session.collaboration.discussion.reviewedAudience.friendsAndTeammates') : null].filter(Boolean).join(' ');
        default:
            return null;
    }
}
