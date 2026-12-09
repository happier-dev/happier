import { createHash } from 'node:crypto';
import { validateWorkflowStoredEnvelopeOuterForModeV1, type WorkflowStoredContentBindingV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';

export class WorkflowStoredContentError extends Error {
    readonly code: "content_unavailable" | "invalid_input";

    constructor(code: "content_unavailable" | "invalid_input") {
        super(code === "content_unavailable" ? "Workflow content is unavailable" : "Workflow content is invalid");
        this.name = "WorkflowStoredContentError";
        this.code = code;
    }
}

/**
 * Bounded digest set of already-admitted outer workflow envelopes (SHA-256 over mode + exact binding + raw bytes).
 * Retains only 64-char hex digests (~32 KiB max, zero raw envelope bytes) so repeated step reads and list queries
 * skip redundant JSON.parse + full Zod graph schema validation on immutable envelopes while always failing closed
 * on any tampered byte, mode mismatch, or binding mismatch.
 */
const MAX_VALIDATED_OUTER_DIGESTS = 512;
const validatedOuterDigests = new Set<string>();

function computeValidatedOuterDigest(params: Readonly<{
    raw: string;
    mode: "plain" | "e2ee";
    binding: WorkflowStoredContentBindingV1;
}>): string {
    const hash = createHash('sha256');
    hash.update(params.mode);
    hash.update('\0');
    const bindingRecord = params.binding as Readonly<Record<string, unknown>>;
    const keys = Object.keys(bindingRecord).sort();
    for (const key of keys) {
        const value = bindingRecord[key];
        hash.update(key);
        hash.update('=');
        hash.update(value === null ? '\u0001null' : value === undefined ? '\u0001undef' : `${typeof value}:${String(value)}`);
        hash.update('\0');
    }
    hash.update('\u0002');
    hash.update(params.raw);
    return hash.digest('hex');
}

/** Ciphertext-blind Account-mode validation shared by parent and invocation bodies. */
export function assertWorkflowStoredEnvelopeOuterForMode(params: Readonly<{
    raw: string;
    mode: "plain" | "e2ee";
    binding: WorkflowStoredContentBindingV1;
}>): void {
    const digest = computeValidatedOuterDigest(params);
    if (validatedOuterDigests.has(digest)) return;
    const result = validateWorkflowStoredEnvelopeOuterForModeV1({
        mode: params.mode, binding: params.binding, serializedEnvelope: params.raw,
    });
    if (result.kind === "available") {
        if (validatedOuterDigests.size >= MAX_VALIDATED_OUTER_DIGESTS) {
            const oldest = validatedOuterDigests.values().next().value;
            if (oldest !== undefined) validatedOuterDigests.delete(oldest);
        }
        validatedOuterDigests.add(digest);
        return;
    }
    throw new WorkflowStoredContentError(result.kind === "modeMismatch" ? "content_unavailable" : "invalid_input");
}
