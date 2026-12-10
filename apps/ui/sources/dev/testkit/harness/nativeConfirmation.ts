import { onTestFinished, vi } from 'vitest';
import { Modal } from '@/modal';
import { createDeferred } from '../hooks/createDeferred';

// The confirmation presenter imports the review card on first use. Load it here, during collection, so that
// first presentation is not charged to the test's own wait.
await import('@/components/approvals/ActionConfirmationReview');

/**
 * An Ask from the person's own control confirms in place and creates no Inbox Artifact. Hold the next native
 * confirmation (a plain confirm, or the review card when the Action carries a preview) until the test settles it,
 * so the pending state, a superseding change or a withdrawal can be observed while it waits.
 */
let releaseReviewPresentation: (() => void) | undefined;

export function holdNativeConfirmation() {
    // A second hold in one test must wrap the Modal's own presentation, never the previous hold's, or the earlier
    // (already settled) decision would answer this review card.
    releaseReviewPresentation?.();
    const decision = createDeferred<boolean>();
    const presented: Array<'confirm' | 'review'> = [];
    // The shared Modal mock answers a review card through confirm; one presentation is still one entry.
    let reviewShown = false;
    // A spy over the real Modal, or the shared Modal mock's own confirm.
    const confirm = vi.spyOn(Modal, 'confirm');
    confirm.mockClear();
    confirm.mockImplementationOnce(async () => { if (!reviewShown) presented.push('confirm'); return decision.promise; });
    const wasMock = vi.isMockFunction(Modal.show);
    const previous = wasMock ? vi.mocked(Modal.show).getMockImplementation() : undefined;
    // Wrap the Modal's own presentation: the real method, or the shared mock's behaviour (never the mock itself).
    const present: typeof Modal.show = wasMock ? previous ?? (() => 'native-review') : Modal.show.bind(Modal);
    const reviewPresentation = vi.spyOn(Modal, 'show').mockImplementation(config => {
        const id = present(config);
        const props = config.props;
        if (config.chrome?.testID === 'actions.confirmation-review.modal' && props
            && typeof props === 'object' && 'onAnswer' in props && typeof props.onAnswer === 'function') {
            const answer = props.onAnswer;
            reviewShown = true;
            presented.push('review');
            void decision.promise.then(approved => { answer(approved); Modal.hide(id); });
        }
        return id;
    });
    const release = () => {
        // The shared Modal mock stays a mock with its own behaviour; a real Modal is restored.
        if (!wasMock) reviewPresentation.mockRestore();
        else if (previous) reviewPresentation.mockImplementation(previous);
        else reviewPresentation.mockReset();
        if (releaseReviewPresentation === release) releaseReviewPresentation = undefined;
    };
    releaseReviewPresentation = release;
    onTestFinished(release);
    return { presented, settle: (approved: boolean) => decision.resolve(approved) };
}
