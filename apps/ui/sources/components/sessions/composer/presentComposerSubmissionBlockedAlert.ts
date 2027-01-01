import type { ComposerSubmissionResult } from './composerSubmissionCoordinator';
import { Modal } from '@/modal';
import { t } from '@/text';

/** The draft names a file that lies on another device of this person. */
export function presentAttachmentNotAvailableHereAlert(): void {
    Modal.alert(
        t('composerReferences.attachmentNotAvailableHere'),
        t('composerReferences.attachmentNotAvailableHereDetail'),
    );
}

export function presentComposerSubmissionBlockedAlert(result: ComposerSubmissionResult): void {
    if (result.status !== 'blocked') return;
    if (result.reason === 'attachmentUnavailable' && (result.missingAttachmentReferenceIds?.length ?? 0) > 0) {
        presentAttachmentNotAvailableHereAlert();
        return;
    }
    if (result.reason === 'attachmentUnavailable' || result.reason === 'mediaContentUnavailable') {
        Modal.alert(t('common.error'), t('common.unavailable'));
    }
}
