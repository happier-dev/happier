import type { ComposerSubmissionResult } from './composerSubmissionCoordinator';
import { Modal } from '@/modal';
import { t } from '@/text';

export function presentComposerSubmissionBlockedAlert(result: ComposerSubmissionResult): void {
    if (result.status !== 'blocked') return;
    if (result.reason === 'attachmentUnavailable' && (result.missingAttachmentReferenceIds?.length ?? 0) > 0) {
        Modal.alert(
            t('composerReferences.attachmentNotAvailableHere'),
            t('composerReferences.attachmentNotAvailableHereDetail'),
        );
        return;
    }
    if (result.reason === 'attachmentUnavailable' || result.reason === 'mediaContentUnavailable') {
        Modal.alert(t('common.error'), t('common.unavailable'));
    }
}
