import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DiscussionErrorResponseV1 } from '@happier-dev/protocol/discussions/api';
import { readServerUnreachableFetchCode } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { isDemoUnavailable } from '@/sync/runtime/demoUnavailable';
import { ServerScopedTransportUnavailableError } from '@/sync/runtime/homeCarrier';

export const DISCUSSION_HOME_REQUEST_INTERRUPTED = {
    phase: 'discussion.home_request', errorClass: 'TypeError', errorCode: null, httpStatus: null,
} as const satisfies ActionFailureCauseV1;

export type DiscussionHttpTransport = Readonly<{
    request: (path: string, init?: RequestInit) => Promise<Response>;
    assertCurrent?: () => void;
}>;

/** What a refusal names beside its code: the Team that asks for its own sign-in, or the mentioned people who are missing. */
export function discussionRefusalDetails(parsed: Readonly<{ success: true; data: Readonly<{ error: string }> & Pick<DiscussionErrorResponseV1, 'signInTeamId' | 'missingAccountIds'> }> | Readonly<{ success: false }>) {
    if (!parsed.success) return {};
    const { signInTeamId, missingAccountIds } = parsed.data;
    return signInTeamId !== undefined ? { details: { signInTeamId } } : missingAccountIds !== undefined ? { details: { missingAccountIds } } : {};
}

/** The shared JSON/frame request boundary; server refusals are parsed by the caller. */
export async function requestDiscussionHttp(options: DiscussionHttpTransport, path: string, init: RequestInit): Promise<Response> {
    init.signal?.throwIfAborted();
    options.assertCurrent?.();
    try { return await options.request(path, init); }
    catch (error) {
        if (isDemoUnavailable(error)) throw error;
        if (error instanceof ServerScopedTransportUnavailableError && !init.signal?.aborted) throw error;
        // Once request owns the operation, cancellation cannot prove Home did not commit.
        const code = 'outcome_unknown';
        const disconnected = !init.signal?.aborted && readServerUnreachableFetchCode(error) !== null;
        throw Object.assign(new Error(code), { code, ...(disconnected ? { failureCause: DISCUSSION_HOME_REQUEST_INTERRUPTED } : {}) });
    }
}
