import { CanvasEditProposeInputV1Schema, DiscussionCreateResultV1Schema, DiscussionPostResultV1Schema, DocEditDecisionResultV1Schema } from '@happier-dev/plugin-sdk/actions';
import { z } from 'zod';
import { z as mini } from 'zod/mini';

import { DesignImprovementRoundIdentitySchema } from '../ui/designDisplayedRevision.js';

const proposalPresentationFields = { designName: mini.optional(mini.string()), round: mini.optional(DesignImprovementRoundIdentitySchema) };

/** The published Design command can carry its display title and the round its review opens. */
export const DesignProposalCreateInputSchema: ReturnType<
    typeof mini.safeExtend<typeof CanvasEditProposeInputV1Schema, typeof proposalPresentationFields>
> = mini.safeExtend(CanvasEditProposeInputV1Schema, proposalPresentationFields);

const proposalFacts = {
    designName: z.string().min(1), changeCount: z.number().int().positive(), round: DesignImprovementRoundIdentitySchema.optional(),
};

export const DesignProposalCreateResultSchema: z.ZodUnion<[
    z.ZodObject<typeof DiscussionCreateResultV1Schema.shape & typeof proposalFacts, z.core.$strict>,
    z.ZodObject<typeof DiscussionPostResultV1Schema.shape & typeof proposalFacts, z.core.$strict>,
]> = z.union([
    z.strictObject({ ...DiscussionCreateResultV1Schema.shape, ...proposalFacts }),
    z.strictObject({ ...DiscussionPostResultV1Schema.shape, ...proposalFacts }),
]);

/** Mix returns its native Discussion receipt, and the published proposal Action adds transcript facts. */
export const DesignProposalDiscussionReceiptSchema: z.ZodUnion<[
    typeof DesignProposalCreateResultSchema, typeof DiscussionCreateResultV1Schema, typeof DiscussionPostResultV1Schema,
]> = z.union([
    DesignProposalCreateResultSchema, DiscussionCreateResultV1Schema, DiscussionPostResultV1Schema,
]);

const decisionFacts = z.object({
    builtSettlement: z.discriminatedUnion('state', [
        z.object({ state: z.literal('settled') }),
        z.object({ state: z.literal('failed'), code: z.string(), message: z.string().optional(), historyIncomplete: z.literal(true).optional() }),
    ]).optional(),
});

export const DesignProposalDecisionResultSchema: z.ZodIntersection<
    typeof DocEditDecisionResultV1Schema, typeof decisionFacts
> = z.intersection(DocEditDecisionResultV1Schema, decisionFacts);
