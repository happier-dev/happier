import type { SessionPresentationRecord } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { isSessionPersonallyTrackedForViewer } from '@/sync/domains/session/readState/sessionViewer';
import type { FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';

/** Access-scoped sync supplies rows; retained archived rows never enter active surfaces. */
export function isSessionAdmittedToPersonalActivity(session: SessionPresentationRecord, rulePolicies: readonly FollowPolicyV1[] = []): boolean {
    if (session.archivedAt != null) return false;
    if (rulePolicies.length > 0) return true;
    if (session.viewer !== undefined) {
        // The strict Activity source already selected the canonical `my_work`
        // corpus. Relevance admits assignment, Follow, ownership, participation,
        // pin and explicit attention. A responsible person follows by default, so
        // their unread comes from the default Follow choice matched above, here and
        // on Session list rows; an explicit Unfollow or an Off default stays quiet.
        // Bare Team/Group access has `relevant: false` and stays out of personal
        // surfaces.
        return session.viewer.relevance.relevant
            || session.viewer.attention.needsAttention;
    }
    return isSessionPersonallyTrackedForViewer(session);
}
