import { ReviewHandoverSetResponseV1Schema, type ReviewHandoverFactV1, type ReviewHandoverNoteContentV1, type ReviewHandoverSetInputV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readReviewHumanResource } from '@/sync/domains/reviews/humanApi';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { readReviewJsonResponse } from './readReviewJsonResponse';

/** Gives a Review's round to a person, or takes it back. The message is stored the way the Review itself is. */
export async function setReviewHandover(scope: ServerAccountScope, input: Readonly<{
    reviewId: string;
    roundOrdinal: number;
    recipient: Readonly<{ accountId: string; message: string }> | null;
}>): Promise<ReviewHandoverFactV1 | null> {
    const { reviewId, roundOrdinal, recipient } = input;
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    try {
        const note = recipient ? await (await readReviewHumanResource(account, reviewId)).seal({
            reviewId, roundOrdinal, fromAccountId: scope.accountId, toAccountId: recipient.accountId, message: recipient.message,
        } satisfies ReviewHandoverNoteContentV1) : undefined;
        account.assertCurrent();
        const response = await account.request(`/v1/reviews/${encodeURIComponent(reviewId)}/handover`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ recipientAccountId: recipient?.accountId ?? null, roundOrdinal,
                ...(note ? { note } : {}) } satisfies ReviewHandoverSetInputV1),
        });
        return ReviewHandoverSetResponseV1Schema.parse(await readReviewJsonResponse(response, 'action_failed')).handover;
    } finally { account.dispose(); }
}
