import { CanvasEditProposeInputV1Schema, DiscussionCreateResultV1Schema, DiscussionPostResultV1Schema } from '@happier-dev/plugin-sdk/actions';
import { z } from 'zod/v4';
import { z as mini } from 'zod/mini';

/** The published Design command can include its display title. The shared proposal has no presentation fields. */
export const DesignProposalCreateInputSchema = mini.safeExtend(CanvasEditProposeInputV1Schema, {
    designName: mini.optional(mini.string()),
});

const proposalFacts = { designName: z.string().min(1), changeCount: z.number().int().positive() };

export const DesignProposalCreateResultSchema = z.union([
    z.strictObject({ ...DiscussionCreateResultV1Schema.shape, ...proposalFacts }),
    z.strictObject({ ...DiscussionPostResultV1Schema.shape, ...proposalFacts }),
]);

/** Mix returns its native Discussion receipt, and the published proposal Action adds transcript facts. */
export const DesignProposalDiscussionReceiptSchema = z.union([
    DesignProposalCreateResultSchema, DiscussionCreateResultV1Schema, DiscussionPostResultV1Schema,
]);
