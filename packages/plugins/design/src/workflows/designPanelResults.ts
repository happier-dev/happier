import { z } from 'zod/v4';
import { ArtifactRevisionV1Schema } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { PluginJsonSchemaV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';

import { designId } from '../artifacts/designMarkup.js';

export const DesignPanelVariantRefSchema = z.strictObject({
    serverId: designId, artifactId: designId, revision: ArtifactRevisionV1Schema,
});

export type DesignPanelVariantRef = z.infer<typeof DesignPanelVariantRefSchema>;

export function designPanelVariantRevisionKey({ serverId, artifactId, revision }: DesignPanelVariantRef): string {
    return JSON.stringify([serverId, artifactId, revision.headerVersion, revision.bodyVersion]);
}

export const DesignPanelCandidateSchema = z.strictObject({
    variant: DesignPanelVariantRefSchema,
    frameIds: z.array(designId).min(1),
});

export const DesignPanelCritiqueSchema = z.strictObject({
    ranking: z.array(z.strictObject({ variant: DesignPanelVariantRefSchema, observations: z.array(z.string()) })),
    missing: z.array(DesignPanelVariantRefSchema),
});

export const DesignPanelVariantOutcomesSchema = z.array(z.discriminatedUnion('status', [
    z.strictObject({ index: z.number().int().nonnegative(), status: z.literal('completed'),
        results: z.strictObject({ variant: DesignPanelCandidateSchema }) }),
    z.strictObject({ index: z.number().int().nonnegative(), status: z.literal('failed'), reason: z.string() }),
]));

export const DesignPanelJudgeCandidatesResultSchema = z.strictObject({ judgeCandidates: z.array(DesignPanelCandidateSchema).min(1).optional() });

export const DesignPanelJudgeOutcomesSchema = z.array(z.discriminatedUnion('status', [
    z.strictObject({ index: z.number().int().nonnegative(), status: z.literal('completed'),
        results: z.strictObject({ prepareJudge: DesignPanelJudgeCandidatesResultSchema, critique: DesignPanelCritiqueSchema.optional() }) }),
    z.strictObject({ index: z.number().int().nonnegative(), status: z.literal('failed'), reason: z.string() }),
])).max(1);

export const DesignPanelSummarySchema = z.strictObject({
    variants: DesignPanelVariantOutcomesSchema,
    critique: z.discriminatedUnion('status', [
        DesignPanelCritiqueSchema.extend({ status: z.literal('completed') }),
        z.strictObject({ status: z.literal('failed'), reason: z.string() }),
    ]).optional(),
});

export const designPanelJsonSchema = (schema: z.ZodType) => PluginJsonSchemaV2Schema.parse(
    z.toJSONSchema(schema, { target: 'draft-07', unrepresentable: 'throw' }),
);
