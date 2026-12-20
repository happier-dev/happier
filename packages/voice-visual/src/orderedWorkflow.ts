import type { BrowserAutomationActionRequestV1 } from '@happier-dev/protocol/browser/automation/v1';
import type {
    VoiceVisualCodeModeExecute,
    VoiceVisualFormStep as FormStep,
    VoiceVisualReviewedSubmit as ReviewedSubmit,
    VoiceVisualReviewedSubmitOperands as ReviewedSubmitOperands,
    VoiceVisualToolSettlement as VoiceToolSettlement,
    VoiceVisualToolStep as VoiceToolStep,
    VoiceVisualWorkflowHost,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

/** Reuse the Voice turn barrier for whole-group preparation, ordered writes and typed skipped results. */
export function executeOrderedWorkflow<Call, Result>(
    steps: readonly FormStep<Call>[],
    signal: AbortSignal,
    host: VoiceVisualWorkflowHost<Call, Result>,
): Promise<Result[]> {
    return host.executeSequence(
        steps,
        step => {
            if (step.kind === 'action') return host.prepareAction(step.call);
            return prepareReviewedSubmit(step.proposal, async input => {
                const { locator, field } = input.payload.reviewedClick;
                const proposal = { locator, field: { ...field } };
                const confirmed = await host.confirmReviewedSubmit(proposal, signal);
                if (!confirmed || signal.aborted) {
                    return { result: host.cancelUnstarted(step), permitsNextEffect: false };
                }
                return host.executeReviewedClick(input, signal);
            });
        },
        signal,
        step => host.cancelUnstarted(step),
    );
}

/** Prepare a click that only the Browser adapter's reviewed-submit path can execute. */
export function prepareReviewedSubmit<Result>(
    proposal: ReviewedSubmit,
    executeReviewedClick: (input: ReviewedSubmitOperands) => Promise<VoiceToolSettlement<Result>>,
): VoiceToolStep<Result> {
    const payload = {
        reviewedClick: { locator: proposal.locator, field: { ...proposal.field } },
    } satisfies BrowserAutomationActionRequestV1['payload'];
    return {
        readOnly: false,
        run() {
            return executeReviewedClick({ payload });
        },
    };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Run typed operations through the same broker as Code Mode, using its admitted requester. */
export async function executeVoiceCodeModeOperation<Result>(
    request: unknown,
    execute: VoiceVisualCodeModeExecute<Result>,
    signal: AbortSignal,
) {
    signal.throwIfAborted();
    if (isRecord(request) && Object.keys(request).length === 2) {
        const { operation, input } = request;
        if ((operation === 'search' || operation === 'describe' || operation === 'call') && isRecord(input)) {
            return execute(operation, input, signal);
        }
    }
    return { ok: false, errorCode: 'invalid_parameters', error: 'Expected a Code Mode operation and its input.' } as const;
}
