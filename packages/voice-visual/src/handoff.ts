import type {
    VoiceVisualCapture as Capture,
    VoiceVisualDraftReceipt as DraftReceipt,
    VoiceVisualHandoffDestination as Destination,
    VoiceVisualHandoffHost as HandoffHost,
    VoiceVisualRecipientLink as RecipientLink,
    VoiceVisualRefusal,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

type Refusal = Readonly<{ ok: false; errorCode: string }>;
type Intent = 'send' | 'delegate';

type Review<Media> = Readonly<{ capture: Media; signal: AbortSignal }>;

function refuse(code: VoiceVisualRefusal['errorCode']): VoiceVisualRefusal {
    return { ok: false, errorCode: code, error: code };
}

export function createVisualHandoff<Media extends Capture, AttachRefusal extends Refusal, DeliverRefusal extends Refusal>(
    attemptSignal: AbortSignal,
    host: HandoffHost<Media, AttachRefusal, DeliverRefusal>,
) {
    let current: {
        review: Review<Media>;
        cancel: AbortController;
        detachSource(): void;
        attaching: boolean;
    } | null = null;
    let reviewedDraft: DraftReceipt | null = null;
    let delivering = false;
    let recipientLink: RecipientLink | null = null;

    function close(review: Review<Media>): void {
        if (current?.review !== review) return;
        const { cancel, detachSource } = current;
        current = null;
        detachSource();
        cancel.abort();
    }

    attemptSignal.addEventListener('abort', () => {
        if (current) close(current.review);
        reviewedDraft = null;
    }, { once: true });

    return {
        offer(capture: Media, sourceSignal: AbortSignal): Review<Media> | null {
            if (attemptSignal.aborted || sourceSignal.aborted) return null;
            if (current) close(current.review);
            reviewedDraft = null;
            const cancel = new AbortController();
            const review = { capture, signal: cancel.signal };
            const onSourceEnd = () => close(review);
            current = {
                review, cancel, attaching: false,
                detachSource: () => sourceSignal.removeEventListener('abort', onSourceEnd),
            };
            sourceSignal.addEventListener('abort', onSourceEnd, { once: true });
            return review;
        },
        dismiss: close,
        async attach(review: Review<Media>, destination: Destination) {
            const active = current;
            if (active?.review !== review || active.attaching) return refuse('tool_cancelled');
            active.attaching = true;
            try {
                const result = await host.attach(review.capture, destination, review.signal);
                if (result.ok && current === active) {
                    reviewedDraft = result.receipt;
                    close(review);
                }
                return result;
            } finally {
                active.attaching = false;
            }
        },
        async handoff(receipt: DraftReceipt, intent: Intent) {
            if (reviewedDraft !== receipt) return refuse('target_unavailable');
            if (delivering) return refuse('tool_cancelled');
            delivering = true;
            try {
                const result = await host.deliver(receipt, intent, attemptSignal);
                if (result.ok) {
                    if (reviewedDraft === receipt) reviewedDraft = null;
                    recipientLink = result.link;
                }
                return result;
            } finally {
                delivering = false;
            }
        },
        readRecipientLink: () => recipientLink,
    };
}
