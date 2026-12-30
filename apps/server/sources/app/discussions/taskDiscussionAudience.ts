import type { DiscussionAudiencePreviewV1 } from '@happier-dev/protocol/discussions/participants';
import { isInternalTaskReferenceV1, type TriageEntryRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';

import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { captureReadSnapshot } from '@/storage/captureReadSnapshot';

import { isDiscussionCredentialCurrentInTx } from './access';
import { readExistingTaskDiscussionAudienceInTx } from './accessService';
import { admitTaskDiscussionCreationInTx } from './mutations';
import { projectDiscussionAccountActorsInTx } from './projection';
import { projectFirstTaskDiscussionAudiencePreviewInTx, taskDiscussionNamedReaderIds } from './reviewedAudience';
import { discussionFailure, discussionSuccess, type DiscussionResult } from './serviceTypes';
import { readTaskDiscussionIdForAnchorInTx } from './taskDiscussionIdentity';

export function readTaskDiscussionAudience(input: Readonly<{
    actorAccountId: string;
    authentication: SessionAccessAuthentication;
    ref: TriageEntryRefV1;
    reviewedAudience?: string;
}>): Promise<DiscussionResult<DiscussionAudiencePreviewV1>> {
    return captureReadSnapshot(async tx => {
        const { actorAccountId, authentication, ref } = input;
        if (!isInternalTaskReferenceV1(ref)) return discussionFailure('discussion_not_found');
        const discussionId = await readTaskDiscussionIdForAnchorInTx(tx, actorAccountId, ref);
        if (!discussionId) return discussionFailure('discussion_not_found');
        if (await tx.discussion.findUnique({ where: { id: discussionId }, select: { id: true } })) {
            return readExistingTaskDiscussionAudienceInTx(tx, { ...input, discussionId });
        }
        if (!await isDiscussionCredentialCurrentInTx(tx, { accountId: actorAccountId, authentication })) {
            return discussionFailure('discussion_not_found');
        }
        const task = await admitTaskDiscussionCreationInTx(tx, { ...input, includeAudience: true, includeKey: true });
        if (!task.ok) return task;
        const { audienceAccountIds, audienceGrantFacts, key } = task.value;
        if (!audienceAccountIds || !key || (key.kind === 'task' && !key.encryptedDataKey)) {
            return discussionFailure('discussion_content_unavailable');
        }
        const ownerAccountId = task.value.address.ownerAccountId;
        const accountIds = new Set([ownerAccountId, actorAccountId,
            ...taskDiscussionNamedReaderIds(new Set(audienceAccountIds), audienceGrantFacts)]);
        const actors = await projectDiscussionAccountActorsInTx(tx, [],
            [...accountIds].map(accountId => ({ discussionId, accountId })), new Map([[discussionId, audienceAccountIds]]));
        const accountActors = actors.participants.flatMap(actor => actor ? [actor] : []);
        const audiencePreview = await projectFirstTaskDiscussionAudiencePreviewInTx(tx, task.value, actorAccountId, accountActors, input.reviewedAudience);
        return audiencePreview.reviewedAudience
            ? discussionSuccess(audiencePreview)
            : discussionFailure('discussion_content_unavailable');
    });
}
