import type { DiscussionRepositoryStatus } from '@/sync/ops/discussions/discussionRepository';
import { t } from '@/text';

export function readDiscussionListFailureLine(status: DiscussionRepositoryStatus, errorCode: string | null | undefined): string {
    switch (status) {
        case 'offline': return t('session.collaboration.discussion.offline');
        case 'revoked': return t('session.collaboration.pane.revokedTitle');
        case 'locked': return errorCode === 'discussion_encryption_mode_mismatch'
            ? t('session.collaboration.discussion.modeMismatch')
            : t('session.collaboration.pane.lockedTitle');
        default: return t('session.collaboration.discussion.loadError');
    }
}
