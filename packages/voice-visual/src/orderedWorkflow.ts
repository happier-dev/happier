import type { BrowserAutomationActionRequestV1 } from '@happier-dev/protocol/browser/automation/v1';
import type {
    VoiceVisualCodeModeExecute,
    VoiceVisualOrderedWorkflow,
    VoiceVisualFormStep as FormStep,
    VoiceVisualReviewedSubmit as ReviewedSubmit,
    VoiceVisualReviewedSubmitOperands as ReviewedSubmitOperands,
    VoiceVisualToolSettlement as VoiceToolSettlement,
    VoiceVisualToolStep as VoiceToolStep,
    VoiceVisualWorkflowHost,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

/**
 * One cursor per dependent sequence. Each run reuses the Voice turn barrier for whole-group preparation,
 * ordered writes and typed skipped results, then keeps only the unstarted suffix. A decline, refusal or
 * takeover leaves that suffix pending; a resume runs it, or the person's revision of it, without the
 * executed prefix. The cursor lives with the live turn that holds it and is never persisted.
 */
export function createOrderedWorkflow<Call>(steps: readonly FormStep<Call>[]): VoiceVisualOrderedWorkflow<Call> {
    let pending = steps;
    return {
        pending: () => pending,
        async run<Result>(signal: AbortSignal, host: VoiceVisualWorkflowHost<Call, Result>, revised?: readonly FormStep<Call>[]) {
            if (revised) pending = revised;
            const current = pending;
            // Copies give repeated steps distinct identities, so the started count is exact.
            const order = new Map(current.map((step, index) => [{ ...step }, index] as const));
            let started = 0;
            const begin = (step: FormStep<Call>) => { started = Math.max(started, order.get(step)! + 1); };
            try {
                return await runOrderedSteps([...order.keys()], signal, host, begin);
            } finally {
                pending = current.slice(started);
            }
        },
    };
}

function runOrderedSteps<Call, Result>(
    steps: readonly FormStep<Call>[],
    signal: AbortSignal,
    host: VoiceVisualWorkflowHost<Call, Result>,
    begin: (step: FormStep<Call>) => void,
): Promise<Result[]> {
    return host.executeSequence(
        steps,
        step => {
            if (step.kind === 'action') {
                const prepared = host.prepareAction(step.call);
                if (!('run' in prepared)) return prepared;
                return { readOnly: prepared.readOnly, run: () => { begin(step); return prepared.run(); } };
            }
            return prepareReviewedSubmit(step.proposal, async input => {
                const { locator, field } = input.payload.reviewedClick;
                const proposal = { locator, field: { ...field } };
                const confirmed = await host.confirmReviewedSubmit(proposal, signal);
                if (!confirmed || signal.aborted) {
                    return { result: host.cancelUnstarted(step), permitsNextEffect: false };
                }
                begin(step);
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
