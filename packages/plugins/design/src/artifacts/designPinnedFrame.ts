import { z } from 'zod';
import type { $ZodType } from 'zod/v4/core';
import {
    ArtifactRevisionV1Schema,
    CanvasArtifactRefV1Schema,
    CanvasDesignIdV1Schema as designId,
} from '@happier-dev/plugin-sdk/resources';

// Keep declaration emit on public Zod types while reusing the SDK validator.
const artifactRef: $ZodType<z.output<typeof CanvasArtifactRefV1Schema>> = CanvasArtifactRefV1Schema;

export const DesignPinnedFrameSchema = z.strictObject({
    ref: artifactRef,
    revision: ArtifactRevisionV1Schema,
    frameId: designId,
    frameRevision: z.number().int().positive(),
});
export type DesignPinnedFrame = z.infer<typeof DesignPinnedFrameSchema>;
