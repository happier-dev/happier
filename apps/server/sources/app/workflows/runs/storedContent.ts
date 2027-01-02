import { createWorkflowStoredEnvelopeBatchValidatorV1, parseWorkflowStoredContentEnvelopeV1, validateWorkflowStoredEnvelopeOuterForModeV1, workflowStoredContentReadErrorCodeV1, type WorkflowStoredContentBindingV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';

/** Classifies the stored form. Each content reader still validates its own binding. */
export function readWorkflowStoredEnvelopeMode(raw: string): "plain" | "e2ee" | null {
    const envelope = parseWorkflowStoredContentEnvelopeV1(raw);
    if (!envelope) return null;
    return envelope.t === "plain" ? "plain" : "e2ee";
}

export class WorkflowStoredContentError extends Error {
    readonly code: "content_unavailable" | "history_not_readable" | "invalid_input";

    constructor(code: "content_unavailable" | "history_not_readable" | "invalid_input") {
        super(code === "invalid_input" ? "Workflow content is invalid" : "Workflow content is unavailable");
        this.name = "WorkflowStoredContentError";
        this.code = code;
    }
}

type WorkflowStoredEnvelopeAssertionInput = Readonly<{
    raw: string;
    mode: "plain" | "e2ee";
    binding: WorkflowStoredContentBindingV1;
    allowReviewUpdateAttribution?: boolean;
}>;

/** Ciphertext-blind Account-mode validation shared by parent and invocation bodies. */
export function assertWorkflowStoredEnvelopeOuterForMode(
    params: WorkflowStoredEnvelopeAssertionInput,
    validate: ReturnType<typeof createWorkflowStoredEnvelopeBatchValidatorV1> = validateWorkflowStoredEnvelopeOuterForModeV1,
): void {
    const result = validate({ mode: params.mode, binding: params.binding, serializedEnvelope: params.raw,
        allowReviewUpdateAttribution: params.allowReviewUpdateAttribution });
    if (result.kind === "available") return;
    throw new WorkflowStoredContentError(result.kind === "modeMismatch" ? "content_unavailable" : "invalid_input");
}

/** What the Home kept isn't the reader's input: it gives the same reason a device gives for sealed content. */
export function assertKeptWorkflowStoredEnvelopeReadable(params: WorkflowStoredEnvelopeAssertionInput): void {
    const result = validateWorkflowStoredEnvelopeOuterForModeV1({ mode: params.mode, binding: params.binding,
        serializedEnvelope: params.raw, allowReviewUpdateAttribution: params.allowReviewUpdateAttribution });
    if (result.kind !== "available") throw new WorkflowStoredContentError(workflowStoredContentReadErrorCodeV1(result));
}

export function createWorkflowStoredEnvelopeBatchAssertion() {
    // The validator checks one known serialized envelope type at a time.
    const validate = createWorkflowStoredEnvelopeBatchValidatorV1();
    return (params: WorkflowStoredEnvelopeAssertionInput) => assertWorkflowStoredEnvelopeOuterForMode(params, validate);
}
