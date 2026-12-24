import type { Prisma } from '@prisma/client';
import type { DiscussionPublicReviewLinkV1 } from '@happier-dev/protocol/discussions/models';

import { artifactVisibleWhere } from '@/app/artifacts/artifactClassification';
import type { Tx } from '@/storage/inTx';

import { isPublicSessionShareActive } from './publicSessionSharePublication';

/** The links whose guests this Account answers: its own Artifact, published by itself on this Home. */
export function ownedArtifactReviewShareWhere(accountId: string) {
    return {
        sessionId: null,
        createdByUserId: accountId,
        cloudDesignSourceHasContentKey: null,
        artifact: { accountId, ...artifactVisibleWhere },
    } satisfies Prisma.PublicSessionShareWhereInput;
}

/** The live link behind each owned review Discussion; a closed, expired or comment-less link is absent. */
export async function readOwnedReviewDiscussionLinksInTx(tx: Tx, input: Readonly<{
    accountId: string; discussionIds: readonly string[];
}>): Promise<ReadonlyMap<string, DiscussionPublicReviewLinkV1>> {
    if (input.discussionIds.length === 0) return new Map();
    const shares = await tx.publicSessionShare.findMany({
        where: { ...ownedArtifactReviewShareWhere(input.accountId), reviewDiscussionId: { in: [...input.discussionIds] },
            commentMode: { not: 'off' } },
        select: { id: true, artifactId: true, reviewDiscussionId: true, commentVisibility: true, expiresAt: true },
    });
    return new Map(shares.flatMap(share => share.artifactId && share.reviewDiscussionId && isPublicSessionShareActive(share)
        ? [[share.reviewDiscussionId, { artifactId: share.artifactId, shareId: share.id,
            everyoneSeesComments: share.commentVisibility === 'everyone' }] as const] : []));
}
