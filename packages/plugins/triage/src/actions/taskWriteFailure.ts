import { readPluginActionFailureAuthorPayload } from '@happier-dev/plugin-sdk/actions';
import { isActionOutcomeUnknownErrorCodeV1, isPluginError } from '@happier-dev/plugin-sdk/errors';
import { readPluginErrorRequestIdV1 } from '@happier-dev/plugin-sdk';
import type { TriageTaskWriteInvocationFailureV1, TriageTaskWriteResultV1 } from '@happier-dev/triage-protocol/v1';

/** Translate only failures received from the host Action transport, which owns dispatch evidence. */
export function triageTaskWriteInvocationFailureV1(
    error: unknown,
): Exclude<TriageTaskWriteResultV1, { kind: 'applied' }> {
    const result = triageTaskLinkInvocationFailureV1(error);
    if (result.kind !== 'refused') return result;
    const request = result.requestId === undefined ? {} : { requestId: result.requestId };
    // The host validates the targeted result after the source Action returns.
    if (result.reason === 'plugin_targeted_operation_result_invalid') {
        return { kind: 'uncertain', failure: { class: 'unknown', code: result.reason, ...request } };
    }
    // The App's Action admission reports this code when the Home could not answer.
    if (result.reason === 'server_unreachable') {
        return { kind: 'failed', failure: { class: 'transient', code: result.reason, ...request } };
    }
    return result;
}

/** Relationship repairs use the link settlement envelope after the Task itself has landed. */
export function triageTaskLinkInvocationFailureV1(error: unknown): TriageTaskWriteInvocationFailureV1 {
    if (!isPluginError(error)) return { kind: 'uncertain' };
    const requestId = readPluginErrorRequestIdV1(error);
    const details = error.details;
    const effectAttempted = error.data.effectAttempted ?? (
        details !== null && typeof details === 'object' && 'effectAttempted' in details && details.effectAttempted === true
    );
    if (!isActionOutcomeUnknownErrorCodeV1(error.code) && !effectAttempted) {
        return { kind: 'refused', reason: error.code,
            ...(error.data.message === undefined ? {} : { message: error.data.message }),
            details: { ...readPluginActionFailureAuthorPayload(error.data) }, retryable: error.retryable,
            ...(requestId === undefined ? {} : { requestId }) };
    }
    return { kind: 'uncertain', failure: { class: 'unknown', code: error.code, ...(requestId === undefined ? {} : { requestId }) } };
}
