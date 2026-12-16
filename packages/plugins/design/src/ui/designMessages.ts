import { SessionInputHandoffResultV1Schema, type ActionSessionAddressV1 } from '@happier-dev/plugin-sdk/sessions';

/** A message a person can read: never `internal_error` or a bare error code (a PluginError without its own message). */
export function readableDesignMessage(message: string | undefined) {
    return message && !/\binternal_error\b|^[a-z][a-z0-9_]*(?:[_.-][a-z0-9_]+)+$/u.test(message) ? message : undefined;
}

export function errorMessage(error: unknown, fallback: string) {
    return (error instanceof Error ? readableDesignMessage(error.message) : undefined) ?? fallback;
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
