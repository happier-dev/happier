import type { DiscussionErrorResponseV1 } from '@happier-dev/protocol/discussions/api';
import { isDemoUnavailable } from '@/sync/runtime/demoUnavailable';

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
        // Once request owns the operation, cancellation cannot prove Home did not commit.
        const code = 'outcome_unknown';
        throw Object.assign(new Error(code), { code });
    }
}
