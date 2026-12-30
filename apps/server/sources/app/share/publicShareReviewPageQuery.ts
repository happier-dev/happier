import { DISCUSSION_DEFAULT_PAGE_SIZE_V1, DISCUSSION_MAX_PAGE_SIZE_V1 } from '@happier-dev/protocol/discussions/api';
import { DiscussionLocalIdSchema } from '@happier-dev/protocol/discussions/content';
import { z } from 'zod/mini';

export const pageQueryShape = {
    beforeSeq: z.optional(z.coerce.number().check(z.int(), z.minimum(1))),
    limit: z._default(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(DISCUSSION_MAX_PAGE_SIZE_V1)), DISCUSSION_DEFAULT_PAGE_SIZE_V1),
};
export const artifactReviewOwnerPageQuerySchema = z.object({
    ...pageQueryShape, messageSeq: pageQueryShape.beforeSeq, localId: z.optional(DiscussionLocalIdSchema),
}).check(z.refine(({ localId, messageSeq, beforeSeq }) =>
    [localId, messageSeq, beforeSeq].filter(value => value !== undefined).length <= 1));
