import { CloudDesignPreviewDestinationV1Schema } from '@happier-dev/plugin-sdk/resources';
import { z } from 'zod/v4';

const preview = z.object({ artifactId: z.string().min(1) });

export const DesignPreviewListResultSchema = z.object({
    previews: z.array(preview),
    cloudPreviews: z.array(preview.extend({ cloudDestination: CloudDesignPreviewDestinationV1Schema })).optional(),
});

export type DesignPreviewListResult = z.output<typeof DesignPreviewListResultSchema>;
