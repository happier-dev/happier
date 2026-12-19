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
        step => step.kind === 'action'
            ? host.prepareAction(step.call)
            : prepareReviewedSubmit(step.proposal, input => host.executeReviewedClick(input, signal)),
        signal,
        step => host.cancelUnstarted(step),
    );
}

/** Prepare a Browser click payload and the host's guard for that click. */
export function prepareReviewedSubmit<Result>(
    proposal: ReviewedSubmit,
    executeReviewedClick: (input: ReviewedSubmitOperands) => Promise<VoiceToolSettlement<Result>>,
): VoiceToolStep<Result> {
    const payload = { locator: proposal.locator } satisfies BrowserAutomationActionRequestV1['payload'];
    const reviewedClick = { field: { locator: proposal.field.locator, value: proposal.field.value } };
    return {
        readOnly: false,
        run() {
            // The host consumes reviewedClick as a guard and sends payload in the Browser request.
            return executeReviewedClick({ payload, reviewedClick });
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
