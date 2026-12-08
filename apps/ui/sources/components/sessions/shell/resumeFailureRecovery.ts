import {
    CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES,
    isConnectedServiceResumeUnreachableSpawnErrorDetail,
} from '@happier-dev/protocol';

/**
 * Whether a failed resume can continue in a new Session seeded with this Session's history.
 *
 * A connected-account resume is refused by the daemon before the agent starts when the agent's own
 * conversation cannot be reached in the account's state (deleted, never shared, another machine). The
 * agent's state is gone, but Happier's transcript is not, so Replay can carry the work on. This is the
 * daemon-side counterpart of the in-session `continue_with_history` notice the CLI posts when the
 * agent itself reports its conversation missing. A plumbing fault (missing gate inputs) is not offered.
 */
export function canContinueFailedResumeWithHistory(result: Readonly<{ errorDetail?: unknown }>): boolean {
    const detail = result.errorDetail;
    if (!isConnectedServiceResumeUnreachableSpawnErrorDetail(detail)) return false;
    return detail.reason !== CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.resumeReachabilityInputsMissing;
}
