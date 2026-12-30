import { isRecord } from '@happier-dev/plugin-sdk';
import { DeploymentEnvironmentRefV1Schema } from '@happier-dev/plugin-sdk/resources';
import { z } from 'zod/v4';

import { designId } from '../artifacts/designMarkup.js';

export const DesignPanelVisitorTestSchema = z.strictObject({
    key: designId,
    comparisonVersionId: z.optional(designId),
    environment: DeploymentEnvironmentRefV1Schema,
});

export type DesignPanelVisitorTest = z.infer<typeof DesignPanelVisitorTestSchema>;

export function readDesignPanelVisitorTest(accepted: unknown): DesignPanelVisitorTest | undefined {
    return isRecord(accepted) ? DesignPanelVisitorTestSchema.safeParse(accepted.visitorTest).data : undefined;
}
