import { SessionInputHandoffResultV1Schema, type ActionSessionAddressV1 } from '@happier-dev/plugin-sdk/sessions';
import { readPluginErrorRequestIdV1 } from '@happier-dev/plugin-sdk';
import { isPluginError, type PluginError } from '@happier-dev/plugin-sdk/errors';
import { presentActionFailure, type PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

/** A message a person can read: never `internal_error` or a bare error code (a PluginError without its own message). */
export function readableDesignMessage(message: string | undefined) {
    return message && !/\binternal_error\b|^[a-z][a-z0-9_]*(?:[_.-][a-z0-9_]+)+$/u.test(message) ? message : undefined;
}

/** Design's own sentences are plain Errors; a runtime or schema error (TypeError, ZodError) has no words for a person. */
export function errorMessage(error: unknown, fallback: string) {
    return (error instanceof Error && (error.name === 'Error' || isPluginError(error)) ? readableDesignMessage(error.message) : undefined) ?? fallback;
}

/** The host's words for a refused Action. */
export type PresentDesignFailure = (error: PluginError, signal: AbortSignal) => Promise<string | undefined>;

export function presentDesignActionFailure(
    hostApi: Partial<Parameters<typeof presentActionFailure>[0]>, cause: PluginError, signal: AbortSignal,
) {
    if (typeof hostApi.presentActionFailure !== 'function' || typeof hostApi.version !== 'function') return;
    const message = readableDesignMessage(cause.data.message);
    const requestId = readPluginErrorRequestIdV1(cause);
    return presentActionFailure({
        version: hostApi.version.bind(hostApi),
        presentActionFailure: hostApi.presentActionFailure.bind(hostApi),
    }, {
        ok: false, errorCode: cause.code,
        ...(message === undefined ? {} : { message }),
        ...(requestId === undefined ? {} : { requestId }),
        ...(cause.details === undefined ? {} : { details: cause.details }),
        ...(cause.data.remediation === undefined ? {} : { remediation: cause.data.remediation }),
        ...(cause.data.failureCause === undefined ? {} : { failureCause: cause.data.failureCause }),
    }, { signal });
}

/** The host's reason and next step for a refused Design Action. */
export async function designActionFailureWords(hostApi: PluginUiHostApi, error: PluginError, signal: AbortSignal) {
    const result = await presentDesignActionFailure(hostApi, error, signal);
    if (!result) return undefined;
    const messages = new Set([readableDesignMessage(result.reason), readableDesignMessage(result.nextStep ?? undefined)].filter(Boolean));
    return messages.size > 0 ? [...messages].join(' ') : undefined;
}

/** Why a step failed: the host's words for a refused Action, else the step's own sentence. */
export async function failureText(error: unknown, fallback: string, presentFailure: PresentDesignFailure | undefined, signal: AbortSignal) {
    const words = isPluginError(error) ? await presentFailure?.(error, signal).catch(() => undefined) : undefined;
    return words ?? errorMessage(error, fallback);
}

/** What a Session handoff (`session.input.handoff`) did, in words, and the Session it reached when it reached one. */
export type DesignHandoff = Readonly<{ outcome: string; session?: ActionSessionAddressV1 }>;

/** Reads the handoff's typed result once; a shape the schema refuses is reported as not sent, never guessed. */
export function readDesignHandoff(result: unknown): DesignHandoff {
    const parsed = SessionInputHandoffResultV1Schema.safeParse(result);
    if (!parsed.success) return { outcome: 'The request could not be sent.' };
    const handoff = parsed.data;
    switch (handoff.kind) {
        case 'sendResult': return { outcome: 'Sent to your Session.', session: handoff.session };
        case 'composed': return {
            outcome: 'Ready in the composer; send it when you are.',
            ...(handoff.destination.kind === 'existing' ? { session: handoff.destination.session } : {}),
        };
        case 'creationResult': return { outcome: 'Sent to a new Session.' };
        case 'authoringResult':
            // The new Session's composer either opened, or said why it could not (a retired host, an unusable seed).
            return { outcome: handoff.result.kind === 'opened' || handoff.result.kind === 'browser_tab_handoff_opened'
                ? 'Opened for you to finish and send.' : 'A new Session could not be opened for this request.' };
        case 'approvalPending': return { outcome: 'Waiting for approval before it is sent.' };
        case 'selectionRequired': return { outcome: 'Choose where to send it.' };
        case 'cancelled': return { outcome: 'Not sent.' };
        case 'unavailable': return { outcome: 'No Session can take this request right now.' };
        case 'failed': return { outcome: readableDesignMessage(handoff.failure.error) ?? 'The request could not be sent.' };
    }
}
