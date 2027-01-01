const REQUEST_PREFIX = 'request:';

/** What a person asked goes by its message wherever a Session's work is captured (`projectOwnSessionCaptureRequestV1`). */
export function readSessionCaptureRequestMessageId(ref: string | undefined): string | null {
    return ref?.startsWith(REQUEST_PREFIX) ? ref.slice(REQUEST_PREFIX.length) || null : null;
}
