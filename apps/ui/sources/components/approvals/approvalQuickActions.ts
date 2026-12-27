import { allowsBrowserStepsV1 } from '@happier-dev/protocol/actions/actionIds';

import type { OpenApprovalInboxEntry } from '@/sync/domains/artifacts/approvalArtifactAdmission';
import { readActionApprovalReview } from './actionApprovalReview';

/** Full private input and requester authority are required; a stored projection cannot authorize a shortcut. */
export function canShowApprovalQuickActions(
    entry: OpenApprovalInboxEntry | null,
    serverId: string,
    requesterMayDecide?: boolean,
): boolean {
    if (!entry?.artifact.isDecrypted || !serverId || entry.parsed.family !== 'built_in' || entry.parsed.request.v !== 2) return false;
    const request = entry.strictReviewRequest;
    if (!request || allowsBrowserStepsV1(request.actionId)) return false;
    if (!readActionApprovalReview(request).simple) return false;
    return !request.requesterConfirmation || requesterMayDecide === true;
}
