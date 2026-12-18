import { CloudDesignPreviewDestinationV1Schema } from '@happier-dev/plugin-sdk/resources';
import { z } from 'zod/v4';

/** A Home preview and when its Home copy last changed: the fallback for a copy frozen before copies carried their own facts. */
const preview = z.object({
    artifactId: z.string().min(1),
    frozenAt: z.number().int().nonnegative(),
});
/** A Cloud preview's served facts come from the copy its destination serves, which can lag the Home preview. */
const cloudPreview = z.object({ artifactId: z.string().min(1), cloudDestination: CloudDesignPreviewDestinationV1Schema });

export const DesignPreviewListResultSchema = z.object({
    previews: z.array(preview),
    cloudPreviews: z.array(cloudPreview).optional(),
});

export type DesignPreviewListResult = z.output<typeof DesignPreviewListResultSchema>;
