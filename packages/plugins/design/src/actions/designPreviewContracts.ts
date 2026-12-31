import { CloudDesignPreviewDestinationV1Schema } from '@happier-dev/plugin-sdk/resources';
import { z } from 'zod/v4';

/** What the Home copy asks about its photos, and that copy's own stamp. */
const question = z.object({ text: z.string(), at: z.number() }).optional();
/** A Home preview and when its Home copy last changed: the fallback for a copy frozen before copies carried their own facts. */
const preview = z.object({
    artifactId: z.string().min(1),
    frozenAt: z.number().int().nonnegative(),
    question,
});
/** A Cloud preview's served facts come from the copy its destination serves, which can lag the Home preview. */
const cloudPreview = z.object({ artifactId: z.string().min(1), cloudDestination: CloudDesignPreviewDestinationV1Schema, question });

export const DesignPreviewListResultSchema = z.object({
    previews: z.array(preview),
    cloudPreviews: z.array(cloudPreview).optional(),
});

/** The question whoever has the link reads. A served copy older than the Home copy, as a refused Cloud update leaves it, doesn't hold that question. */
export function readDesignPreviewLinkQuestion(preview: Readonly<{ question?: Readonly<{ text: string; at: number }> }>, served?: Readonly<{ at: number }>): string {
    return preview.question && preview.question.at === served?.at ? preview.question.text : '';
}

export type DesignPreviewListResult = z.output<typeof DesignPreviewListResultSchema>;
