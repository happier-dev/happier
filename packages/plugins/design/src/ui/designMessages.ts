/** A message a person can read: never `internal_error` or a bare error code (a PluginError without its own message). */
export function readableDesignMessage(message: string | undefined) {
    return message && !/\binternal_error\b|^[a-z][a-z0-9_]*(?:[_.-][a-z0-9_]+)+$/u.test(message) ? message : undefined;
}

export function errorMessage(error: unknown, fallback: string) {
    return (error instanceof Error ? readableDesignMessage(error.message) : undefined) ?? fallback;
}

/** The Session handoff's typed result (`session.input.handoff`), said in words; an unknown shape is reported, not guessed. */
export function designHandoffOutcome(result: unknown): string {
    const kind = result !== null && typeof result === 'object' && 'kind' in result ? (result as { kind: unknown }).kind : undefined;
    switch (kind) {
        case 'sendResult': return 'Sent to your Session.';
        case 'creationResult': return 'Sent to a new Session.';
        case 'composed': return 'Ready in the composer; send it when you are.';
        case 'authoringResult': return 'Opened for you to finish and send.';
        case 'approvalPending': return 'Waiting for approval before it is sent.';
        case 'selectionRequired': return 'Choose where to send it.';
        case 'cancelled': return 'Not sent.';
        case 'unavailable': return 'No Session can take this request right now.';
        case 'failed': {
            const failure = (result as { failure?: { message?: unknown } }).failure;
            return typeof failure?.message === 'string' ? failure.message : 'The request could not be sent.';
        }
        default: return 'The request could not be sent.';
    }
}
