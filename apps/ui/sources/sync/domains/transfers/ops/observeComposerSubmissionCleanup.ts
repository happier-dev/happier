import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { isAbortError } from '@/sync/http/abortError';
import { t } from '@/text';

/** A submission owns its outcome. Release failures belong beside that outcome. */
export async function observeComposerSubmissionCleanup(release: (() => Promise<void>) | undefined): Promise<void> {
    try {
        await release?.();
    } catch (error) {
        // Cancelling the observer leaves the Machine's release running.
        if (isAbortError(error)) return;
        publishPresentationNotice({ key: 'composer-submission-cleanup', severity: 'warning', message: t('files.fileCleanupFailed') });
    }
}
