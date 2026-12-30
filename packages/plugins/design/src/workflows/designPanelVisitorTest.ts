import { isRecord } from '@happier-dev/plugin-sdk';
import { DeploymentEnvironmentRefV1Schema } from '@happier-dev/plugin-sdk/resources';
import { z } from 'zod/v4';

import { designId } from '../artifacts/designMarkup.js';

export const DesignPanelVisitorReachSchema = z.enum(['page', 'release']);
export type DesignPanelVisitorReach = z.infer<typeof DesignPanelVisitorReachSchema>;

export const DesignPanelVisitorTestSchema = z.strictObject({
    key: designId,
    comparisonVersionId: z.optional(designId),
    environment: DeploymentEnvironmentRefV1Schema,
    /** On the live page, or built into the app (also when it isn't said). */
    reach: DesignPanelVisitorReachSchema.optional(),
    /** The Agent's own sentence about that choice. */
    reachReason: z.string().optional(),
    pageAddress: z.url({ protocol: /^https?$/ }).optional(),
});
export type DesignPanelVisitorTest = z.infer<typeof DesignPanelVisitorTestSchema>;

export function readDesignPanelVisitorTest(accepted: unknown): DesignPanelVisitorTest | undefined {
    return isRecord(accepted) ? DesignPanelVisitorTestSchema.safeParse(accepted.visitorTest).data : undefined;
}
