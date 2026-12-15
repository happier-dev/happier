/** A message a person can read: never `internal_error` or a bare error code (a PluginError without its own message). */
export function readableDesignMessage(message: string | undefined) {
    return message && !/\binternal_error\b|^[a-z][a-z0-9_]*(?:[_.-][a-z0-9_]+)+$/u.test(message) ? message : undefined;
}

export function errorMessage(error: unknown, fallback: string) {
    return (error instanceof Error ? readableDesignMessage(error.message) : undefined) ?? fallback;
}

/** The Session handoff's typed result (`session.input.handoff`), said in words; an unknown shape is reported, not guessed. */
/** The Session a handoff reached: the one it was sent to, or whose composer now holds it. */
export function designHandoffSession(result: unknown): Readonly<{ serverId: string; sessionId: string }> | undefined {
    if (result === null || typeof result !== 'object') return undefined;
    const record = result as { kind?: unknown; session?: unknown; destination?: unknown };
    const address = record.kind === 'sendResult' ? record.session
        : record.kind === 'composed' && record.destination !== null && typeof record.destination === 'object'
            && (record.destination as { kind?: unknown }).kind === 'existing' ? (record.destination as { session?: unknown }).session
            : undefined;
    if (address === null || typeof address !== 'object') return undefined;
    const { serverId, sessionId } = address as { serverId?: unknown; sessionId?: unknown };
    return typeof serverId === 'string' && typeof sessionId === 'string' ? { serverId, sessionId } : undefined;
}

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
